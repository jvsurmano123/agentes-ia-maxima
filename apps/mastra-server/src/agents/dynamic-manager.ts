/**
 * `DynamicAgentManager` — coração do Máxima Agent Studio (CRUD em tempo real, ZERO restart).
 *
 * Catálogo EFETIVO de uma Organização =
 *   `AGENT_CATALOG` canônico (Git)
 *   ⊕ overrides (`canonical_override`, mesclados sobre o template canônico)
 *   ⊕ agentes customizados (`custom`) e do arquiteto (`architect_sandbox`)
 *   − tombstones (templates canônicos ocultos/apagados nesta Organização).
 *
 * Os `subordinateIds` de cada Diretor são recalculados a partir do `parentDirectorId` dos
 * agentes efetivos: um especialista de Nível 2 recém-criado sob `dir-negocios-pecuaria` é
 * delegável por esse Diretor na requisição seguinte.
 *
 * Para cada Organização o manager constrói (e mantém em cache) o grafo Mastra completo
 * (especialistas → Diretores → orquestrador + Nível 0) com o treinamento vivo
 * (instruções, tom, anti-transbordamento, few-shot), modelo explícito por agente,
 * ferramentas e POPs dinâmicos. O cache é invalidado:
 * - explicitamente por toda escrita do Studio que passa pelos métodos deste manager;
 * - automaticamente quando a "impressão digital" dos registros da Organização no
 *   GovernanceStore muda (escritas por outros caminhos/réplicas: arquiteto, ativação,
 *   outra instância do servidor).
 */
import type { Agent } from "@mastra/core/agent";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import {
  GovernanceError,
  type AgenteDinamicoRecord,
  type AprovadorRef,
  type GovernanceStore,
  type SkillDinamicaRecord,
} from "@maxima/governance-db";
import {
  AgentDefinitionSchema,
  AgentTrainingConfigSchema,
  EffectiveAgentSchema,
  SkillCatalogEntrySchema,
  SkillPopFrontmatterSchema,
  SkillVersionRecordSchema,
  emptyTrainingConfig,
  isCanonicalAgentId,
  isStructuralAgentId,
  modelFamilyOf,
  type AcaoIrreversivelTipo,
  type AgentDefinition,
  type AgentSource,
  type AgentTrainingConfig,
  type AtorRef,
  type CloneAgentRequestSchema,
  type CreateAgentRequestSchema,
  type DeleteAgentResult,
  type DiretoriaAgente,
  type EffectiveAgent,
  type NivelPermissao,
  type PlaygroundPersona,
  type SkillCatalogEntry,
  type SkillPopDocument,
  type SkillPopFrontmatter,
  type SkillVersionRecord,
  type UpdateAgentRequestSchema,
  type UpsertSkillRequestSchema,
} from "@maxima/shared-types";
import { parseSkillMarkdown, SkillParseError, validateSkillPopDocument, type ValidationIssue } from "@maxima/sop-engine";
import type { z } from "zod";
import { DEFAULT_EXECUTOR_MODEL, type MaximaServerConfig } from "../config.js";
import { AGENT_CATALOG, getAgentDefinition, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { defaultTrainingConfigFor } from "../hierarchy/default-training.js";
import { resolverDiretorias } from "../hierarchy/diretoria.js";
import { IDENTIDADES } from "../hierarchy/identidades.js";
import { roleForAgent, type ModelDescription } from "../models/model-resolver.js";
import {
  createHierarchyAgents,
  selectActiveOrgSkills,
  type AgentFactoryDeps,
  type HierarchyAgents,
} from "./factory.js";

type CreateAgentInput = z.output<typeof CreateAgentRequestSchema>;
type UpdateAgentInput = z.output<typeof UpdateAgentRequestSchema>;
type CloneAgentInput = z.output<typeof CloneAgentRequestSchema>;
type UpsertSkillInput = z.output<typeof UpsertSkillRequestSchema>;

/** Erro de validação de POP com a lista de problemas (vira `400 ENTRADA_INVALIDA` com `issues`). */
export class SkillValidationError extends GovernanceError {
  readonly issues: ValidationIssue[];
  readonly warnings: ValidationIssue[];
  constructor(message: string, issues: ValidationIssue[], warnings: ValidationIssue[] = []) {
    super("ENTRADA_INVALIDA", message);
    this.name = "SkillValidationError";
    this.issues = issues;
    this.warnings = warnings;
  }
}

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------
export interface EffectiveCatalog {
  organizationId: string;
  /** Impressão digital dos registros da Organização usados na montagem. */
  fingerprint: string;
  /** Definições efetivas em ordem estável (Nível 0, Diretores, Especialistas canônicos, customizados). */
  definitions: MaximaAgentDefinition[];
  byId: ReadonlyMap<string, MaximaAgentDefinition>;
  training: ReadonlyMap<string, AgentTrainingConfig>;
  /** Modelo explícito por agente (override/customizado com `defaultModel` ≠ canônico). */
  explicitModels: ReadonlyMap<string, string>;
  records: ReadonlyMap<string, AgenteDinamicoRecord>;
  /** Ids canônicos ocultos por tombstone nesta Organização. */
  hidden: string[];
  /** POPs vigentes (`ativo`) da Organização (gatilhos ampliam o roteador). */
  orgSkills: SkillPopDocument[];
  /** Visões `EffectiveAgent` prontas para a API. */
  views: EffectiveAgent[];
}

export interface OrgAgentGraph extends HierarchyAgents {
  catalog: EffectiveCatalog;
}

export interface DynamicAgentManagerDeps {
  store: GovernanceStore;
  factoryDeps: AgentFactoryDeps;
  config: MaximaServerConfig;
  canonicalSkills: readonly SkillPopDocument[];
  /** Organizações conhecidas pelo runtime (para achar a Organização interna na resolução do ator). */
  listOrganizationIds: () => string[];
  /** Liga cada agente construído ao Mastra (logger/observabilidade). */
  attach?: (agent: Agent) => void;
}

// ---------------------------------------------------------------------------
// Helpers puros
// ---------------------------------------------------------------------------
const AGENT_DEF_KEYS = Object.keys(AgentDefinitionSchema.shape) as Array<keyof AgentDefinition>;

/** Recorta somente os campos de `AgentDefinition` (sem metadados de runtime). */
export function toAgentDefinition(def: AgentDefinition): AgentDefinition {
  return AgentDefinitionSchema.parse(Object.fromEntries(AGENT_DEF_KEYS.filter((k) => k in def).map((k) => [k, def[k]])));
}

/** Modelo explícito: `defaultModel` diferente do modelo canônico do agente (ou do executor padrão). */
export function explicitModelOf(def: Pick<AgentDefinition, "id" | "defaultModel">): string | null {
  const canonical = getAgentDefinition(def.id);
  const base = canonical?.defaultModel ?? DEFAULT_EXECUTOR_MODEL;
  return def.defaultModel && def.defaultModel !== base ? def.defaultModel : null;
}

function normalizeKeyword(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

const ID_PREFIXES = /^(fazenda|max|ponte|dir)-/;

function trainingOf(record: AgenteDinamicoRecord | undefined, canonical?: MaximaAgentDefinition): AgentTrainingConfig {
  const fallback = canonical ? defaultTrainingConfigFor(canonical) : emptyTrainingConfig();
  if (!record?.trainingConfig) return fallback;
  const parsed = AgentTrainingConfigSchema.safeParse(record.trainingConfig);
  if (!parsed.success) return fallback;
  const data = parsed.data;
  // Se o override salvou apenas metadados sem customizar instruções/regras, mantém o treinamento canônico visível.
  const vazio =
    data.systemInstructions.trim().length === 0 &&
    data.toneRules.length === 0 &&
    data.antiOverflowRules.length === 0 &&
    data.fewShotExamples.length === 0 &&
    Object.keys(data.customParameters).length === 0;
  return vazio && canonical ? fallback : data;
}

function skillDocFromRecord(r: SkillDinamicaRecord): SkillPopDocument {
  return { frontmatter: r.frontmatter, instructions: r.instructions, references: r.referencesJson ?? {}, source: "organization_override" };
}

function fingerprintOf(records: readonly AgenteDinamicoRecord[], hidden: readonly string[], skills: readonly SkillDinamicaRecord[]): string {
  return JSON.stringify([
    records.map((r) => [r.id, r.agentId, r.status, r.atualizadoEm, r.deletedAt]).sort(),
    [...hidden].sort(),
    skills.map((s) => [s.id, s.status, s.versao, s.deletedAt]).sort(),
  ]);
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------
interface CacheEntry {
  catalog: EffectiveCatalog;
  graph: OrgAgentGraph | null;
}

export class DynamicAgentManager {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly toolIds: ReadonlySet<string>;

  constructor(private readonly deps: DynamicAgentManagerDeps) {
    this.toolIds = new Set(Object.keys(deps.factoryDeps.deterministicTools ?? ALL_DETERMINISTIC_TOOLS));
  }

  // -------------------------------------------------------------------------
  // Cache
  // -------------------------------------------------------------------------
  /** Invalida o cache da Organização (ou de todas). Próxima requisição reconstrói o grafo. */
  invalidate(organizationId?: string): void {
    if (organizationId) this.cache.delete(organizationId);
    else this.cache.clear();
  }

  /** Quantidade de grafos construídos em cache (diagnóstico). */
  cachedOrganizations(): string[] {
    return [...this.cache.entries()].filter(([, e]) => e.graph !== null).map(([id]) => id);
  }

  async getCatalog(organizationId: string): Promise<EffectiveCatalog> {
    const { store } = this.deps;
    const [efetivos, skillRows] = await Promise.all([
      store.listAgentesEfetivos(organizationId),
      store.listSkillsDinamicas(organizationId),
    ]);
    const fingerprint = fingerprintOf(efetivos.registros, efetivos.ocultos, skillRows);
    const cached = this.cache.get(organizationId);
    if (cached && cached.catalog.fingerprint === fingerprint) return cached.catalog;
    const catalog = this.buildCatalog(organizationId, fingerprint, efetivos.registros, efetivos.ocultos, skillRows);
    this.cache.set(organizationId, { catalog, graph: null });
    return catalog;
  }

  /** Grafo Mastra EFETIVO da Organização (construído sob demanda e mantido em cache). */
  async getGraph(organizationId: string, existingCatalog?: EffectiveCatalog): Promise<OrgAgentGraph> {
    const catalog = existingCatalog ?? (await this.getCatalog(organizationId));
    const entry = this.cache.get(organizationId);
    if (entry?.graph && entry.catalog.fingerprint === catalog.fingerprint) return entry.graph;
    const agents = createHierarchyAgents(this.deps.factoryDeps, {
      definitions: catalog.definitions,
      training: catalog.training,
      explicitModels: catalog.explicitModels,
    });
    if (this.deps.attach) for (const agent of Object.values(agents.all)) this.deps.attach(agent);
    const graph: OrgAgentGraph = { ...agents, catalog };
    this.cache.set(organizationId, { catalog, graph });
    return graph;
  }

  async getDefinition(organizationId: string, agentId: string): Promise<MaximaAgentDefinition | undefined> {
    return (await this.getCatalog(organizationId)).byId.get(agentId);
  }

  async getAgent(organizationId: string, agentId: string): Promise<Agent> {
    const graph = await this.getGraph(organizationId);
    const agent = graph.all[agentId];
    if (!agent) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta Organização.`);
    return agent;
  }

  /** Modelo efetivo (honra o modelo explícito do agente) — usado no Raio-X e na prova de independência. */
  describeModel(def: MaximaAgentDefinition): ModelDescription {
    const explicit = explicitModelOf(def);
    return this.deps.factoryDeps.modelResolver.describe({
      role: roleForAgent(def),
      agent: def,
      ...(explicit ? { modelId: explicit } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // Montagem do catálogo efetivo
  // -------------------------------------------------------------------------
  private buildCatalog(
    organizationId: string,
    fingerprint: string,
    registros: readonly AgenteDinamicoRecord[],
    ocultos: readonly string[],
    skillRows: readonly SkillDinamicaRecord[],
  ): EffectiveCatalog {
    const records = new Map<string, AgenteDinamicoRecord>();
    for (const r of registros) if (!r.deletedAt) records.set(r.agentId, r);
    const hidden = [...new Set(ocultos)].filter((id) => !isStructuralAgentId(id));
    const hiddenSet = new Set(hidden);
    const orgSkills = selectActiveOrgSkills(skillRows).map(skillDocFromRecord);
    const allSkills: SkillPopDocument[] = [...this.deps.canonicalSkills, ...orgSkills];

    const skillsOf = (def: Pick<AgentDefinition, "id" | "skillIds">): SkillPopFrontmatter[] =>
      allSkills
        .filter((s) => s.frontmatter.agentId === def.id || def.skillIds.includes(s.frontmatter.name))
        .map((s) => s.frontmatter);

    const training = new Map<string, AgentTrainingConfig>();
    const definitions: MaximaAgentDefinition[] = [];

    for (const canonical of AGENT_CATALOG) {
      if (hiddenSet.has(canonical.id)) continue;
      const rec = records.get(canonical.id);
      const t = trainingOf(rec, canonical);
      training.set(canonical.id, t);
      definitions.push(rec ? this.mergeCanonical(canonical, rec, t) : { ...canonical, subordinateIds: [...canonical.subordinateIds] });
    }
    const customRecords = [...records.values()]
      .filter((r) => !isCanonicalAgentId(r.agentId))
      .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm) || a.agentId.localeCompare(b.agentId));
    for (const rec of customRecords) {
      const t = trainingOf(rec);
      training.set(rec.agentId, t);
      definitions.push(this.customDefinition(rec, t, skillsOf));
    }

    // Recalcula a hierarquia a partir do `parentDirectorId` dos agentes efetivos.
    for (const d of definitions) {
      if (d.tier === 1) d.subordinateIds = definitions.filter((s) => s.tier === 2 && s.parentDirectorId === d.id).map((s) => s.id);
    }
    const orq = definitions.find((d) => d.id === "orquestrador");
    if (orq) orq.subordinateIds = [...definitions.filter((d) => d.tier === 1).map((d) => d.id), "arquiteto-agentes"];

    const byId = new Map(definitions.map((d) => [d.id, d]));
    const explicitModels = new Map<string, string>();
    for (const d of definitions) {
      const m = explicitModelOf(d);
      if (m) explicitModels.set(d.id, m);
    }

    const diretorias = resolverDiretorias(definitions, IDENTIDADES);
    const views = definitions.map((d) =>
      this.toView(d, records.get(d.id), training.get(d.id) ?? emptyTrainingConfig(), diretorias.get(d.id) ?? "Outros"),
    );
    return { organizationId, fingerprint, definitions, byId, training, explicitModels, records, hidden, orgSkills, views };
  }

  private mergeCanonical(canonical: MaximaAgentDefinition, rec: AgenteDinamicoRecord, training: AgentTrainingConfig): MaximaAgentDefinition {
    const d = rec.definition;
    const structural = isStructuralAgentId(canonical.id);
    const extraKeywords = stringArray(training.customParameters?.routingKeywords);
    return {
      ...canonical,
      nome: d.nome ?? canonical.nome,
      descricao: d.descricao ?? canonical.descricao,
      // Nível 0: identidade, frente e posição na hierarquia são imutáveis.
      front: structural ? canonical.front : (d.front ?? canonical.front),
      parentDirectorId: structural || canonical.tier !== 2 ? canonical.parentDirectorId : (d.parentDirectorId ?? canonical.parentDirectorId),
      subordinateIds: [],
      minNivelPermissao: d.minNivelPermissao ?? canonical.minNivelPermissao,
      defaultModel: d.defaultModel ?? canonical.defaultModel,
      ...(d.auditorModel ?? canonical.auditorModel ? { auditorModel: d.auditorModel ?? canonical.auditorModel } : {}),
      deterministicToolIds: d.deterministicToolIds ?? canonical.deterministicToolIds,
      requiredExternalCapabilities: d.requiredExternalCapabilities ?? canonical.requiredExternalCapabilities,
      skillIds: d.skillIds ?? canonical.skillIds,
      requiresCrossModelAudit: d.requiresCrossModelAudit ?? canonical.requiresCrossModelAudit,
      // Ações Irreversíveis vêm do código: um override nunca remove a trava HITL.
      hasIrreversibleActions: canonical.irreversibleActions.length > 0 || d.hasIrreversibleActions === true,
      status: structural ? "ativo" : rec.status,
      irreversibleActions: [...canonical.irreversibleActions],
      requiresDualApproval: canonical.requiresDualApproval,
      routingKeywords: [...new Set([...canonical.routingKeywords, ...extraKeywords])],
    };
  }

  private customDefinition(
    rec: AgenteDinamicoRecord,
    training: AgentTrainingConfig,
    skillsOf: (def: Pick<AgentDefinition, "id" | "skillIds">) => SkillPopFrontmatter[],
  ): MaximaAgentDefinition {
    const d = rec.definition;
    const base: AgentDefinition = {
      ...d,
      id: rec.agentId,
      nome: d.nome ?? rec.nome,
      tier: d.tier ?? rec.tier,
      front: d.front ?? rec.front,
      parentDirectorId: (d.tier ?? rec.tier) === 1 ? null : (d.parentDirectorId ?? rec.parentDirectorId),
      subordinateIds: [],
      skillIds: d.skillIds ?? [],
      deterministicToolIds: d.deterministicToolIds ?? [],
      requiredExternalCapabilities: d.requiredExternalCapabilities ?? [],
      status: rec.status,
    };
    const skills = skillsOf(base);
    // Ações Irreversíveis declaradas nos POPs do agente mantêm a trava HITL também em customizados/clones.
    const irreversibleActions = [
      ...new Set(skills.map((s) => s.irreversibleAction).filter((a): a is AcaoIrreversivelTipo => a !== null)),
    ];
    const keywords = [
      normalizeKeyword(base.nome),
      normalizeKeyword(base.id.replace(ID_PREFIXES, "").replace(/-/g, " ")),
      ...skills.flatMap((s) => s.triggers),
      ...stringArray(training.customParameters?.routingKeywords),
    ].filter((k) => k.length >= 3);
    return {
      ...base,
      hasIrreversibleActions: base.hasIrreversibleActions || irreversibleActions.length > 0,
      irreversibleActions,
      requiresDualApproval: irreversibleActions.includes("confirmacao_pedido_b2b"),
      routingKeywords: [...new Set(keywords)],
    };
  }

  private toView(
    def: MaximaAgentDefinition,
    rec: AgenteDinamicoRecord | undefined,
    training: AgentTrainingConfig,
    diretoria: DiretoriaAgente,
  ): EffectiveAgent {
    const isStructural = isStructuralAgentId(def.id);
    const source: AgentSource = rec ? rec.origin : "canonical";
    return EffectiveAgentSchema.parse({
      ...toAgentDefinition(def),
      subordinateIds: [...def.subordinateIds],
      trainingConfig: training,
      source,
      isStructural,
      deletable: !isStructural && !(def.tier === 1 && def.subordinateIds.length > 0),
      irreversibleActions: [...def.irreversibleActions],
      dynamicRecordId: rec?.id ?? null,
      atualizadoEm: rec?.atualizadoEm ?? null,
      diretoria,
    });
  }

  // -------------------------------------------------------------------------
  // Ator / aprovador (modo conveniência de desenvolvimento)
  // -------------------------------------------------------------------------
  /**
   * Resolve automaticamente um usuário com Nível 4 EFETIVO na Organização: primeiro da
   * própria Organização; para Organizações clientes, um usuário da Organização interna
   * com Carteira Nível 4 para ela. `null` = nenhum disponível.
   */
  async resolveAtor(organizationId: string): Promise<AprovadorRef | null> {
    const { store } = this.deps;
    const org = await store.getOrganizacao(organizationId);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    for (const u of await store.listUsuarios(organizationId)) {
      if (!u.ativo) continue;
      const ref = { userId: u.id, organizationId };
      if ((await store.resolverNivelEfetivo(ref, organizationId)) === 4) return ref;
    }
    if (org.tipo === "cliente") {
      for (const internalId of this.deps.listOrganizationIds()) {
        if (internalId === organizationId) continue;
        const internal = await store.getOrganizacao(internalId);
        if (!internal || internal.tipo !== "interna") continue;
        for (const u of await store.listUsuarios(internalId)) {
          if (!u.ativo) continue;
          const ref = { userId: u.id, organizationId: internalId };
          if ((await store.resolverNivelEfetivo(ref, organizationId)) === 4) return ref;
        }
      }
    }
    return null;
  }

  /** Localiza a Organização de um usuário (própria ou interna com Carteira para `organizationId`). */
  async resolveUserRef(organizationId: string, userId: string): Promise<AprovadorRef> {
    const { store } = this.deps;
    if (await store.getUsuario(organizationId, userId)) return { userId, organizationId };
    for (const otherId of this.deps.listOrganizationIds()) {
      if (otherId === organizationId) continue;
      const other = await store.getOrganizacao(otherId);
      if (!other || other.tipo !== "interna") continue;
      if (await store.getUsuario(otherId, userId)) return { userId, organizationId: otherId };
    }
    throw new GovernanceError("NAO_ENCONTRADO", "Aprovador não encontrado nesta Organização nem na Organização interna.");
  }

  /**
   * Escritas cujo status resultante é `ativo` exigem um ator Nível 4 efetivo. O nível é
   * SEMPRE recalculado (aqui e no GovernanceStore), nunca confiado ao chamador.
   */
  private async atorFor(
    organizationId: string,
    explicit: AtorRef | undefined,
    resultingStatus: string,
  ): Promise<{ aprovador: AprovadorRef | undefined; atorUserId: string | null }> {
    if (explicit) {
      const nivel = await this.deps.store.resolverNivelEfetivo(explicit, organizationId);
      if (resultingStatus === "ativo") {
        if (nivel === null) throw new GovernanceError("NAO_AUTORIZADO", "O ator informado não tem vínculo com esta Organização.");
        if (nivel < 4) {
          throw new GovernanceError("NIVEL_INSUFICIENTE", `Publicar como 'ativo' exige Nível de Permissão 4 (ator tem Nível ${nivel}).`);
        }
      }
      return { aprovador: explicit, atorUserId: explicit.userId };
    }
    if (resultingStatus !== "ativo") {
      const auto = await this.resolveAtor(organizationId).catch(() => null);
      return { aprovador: undefined, atorUserId: auto?.userId ?? null };
    }
    const auto = await this.resolveAtor(organizationId);
    if (!auto) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        "Nenhum usuário com Nível de Permissão 4 disponível nesta Organização para publicar como 'ativo'.",
      );
    }
    return { aprovador: auto, atorUserId: auto.userId };
  }

  // -------------------------------------------------------------------------
  // Validações do servidor
  // -------------------------------------------------------------------------
  private assertTools(ids: readonly string[]): void {
    const unknown = ids.filter((id) => !this.toolIds.has(id));
    if (unknown.length > 0) {
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        `Ferramenta(s) Determinística(s) inexistente(s) em código: ${unknown.join(", ")}. Disponíveis: ${[...this.toolIds].sort().join(", ")}.`,
      );
    }
  }

  private assertHierarchy(catalog: EffectiveCatalog, def: Pick<AgentDefinition, "id" | "tier" | "parentDirectorId" | "front">): void {
    if (def.tier !== 0 && def.front === "estrutural") {
      throw new GovernanceError("ENTRADA_INVALIDA", "A frente 'estrutural' é exclusiva dos agentes de Nível 0.");
    }
    if (def.tier === 1 && def.parentDirectorId !== null) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Diretores (Nível 1) não têm Diretor superior: use parentDirectorId null.");
    }
    if (def.tier === 2) {
      const parent = def.parentDirectorId ? catalog.byId.get(def.parentDirectorId) : undefined;
      if (!parent || parent.tier !== 1) {
        throw new GovernanceError(
          "ENTRADA_INVALIDA",
          `Especialistas (Nível 2) precisam de um Diretor de Nível 1 efetivo nesta Organização (recebido: ${def.parentDirectorId ?? "null"}).`,
        );
      }
    }
  }

  private executorModelOf(def: Pick<AgentDefinition, "id" | "defaultModel">): string {
    return explicitModelOf(def) ?? this.deps.config.models.executor;
  }

  private auditorModelOf(catalog: EffectiveCatalog, override?: Pick<AgentDefinition, "id" | "defaultModel">): string {
    const auditor = override ?? catalog.byId.get("auditor-cross-model");
    return (auditor ? explicitModelOf(auditor) : null) ?? this.deps.config.models.auditor;
  }

  /**
   * Independência cross-model (ADR-0007): o executor de qualquer agente com
   * `requiresCrossModelAudit` e o `auditor-cross-model` efetivo não podem compartilhar família.
   */
  private assertCrossModel(catalog: EffectiveCatalog, next: AgentDefinition): void {
    const violar = (msg: string): never => {
      throw new GovernanceError("INDEPENDENCIA_CROSS_MODEL", msg);
    };
    if (next.id === "auditor-cross-model") {
      const auditorModel = this.auditorModelOf(catalog, next);
      const fam = modelFamilyOf(auditorModel);
      if (fam === modelFamilyOf(this.deps.config.models.executor)) {
        violar(`O auditor-cross-model (${auditorModel}) não pode usar a mesma família do executor configurado (${this.deps.config.models.executor}).`);
      }
      for (const d of catalog.definitions) {
        if (!d.requiresCrossModelAudit) continue;
        const exec = this.executorModelOf(d);
        if (modelFamilyOf(exec) === fam) {
          violar(`O auditor-cross-model (${auditorModel}) teria a mesma família do executor de '${d.id}' (${exec}).`);
        }
      }
      return;
    }
    if (!next.requiresCrossModelAudit) return;
    const exec = this.executorModelOf(next);
    const auditorModel = this.auditorModelOf(catalog);
    if (modelFamilyOf(exec) === modelFamilyOf(auditorModel)) {
      violar(`'${next.id}' exige auditoria cross-model: o executor (${exec}) não pode ser da mesma família do auditor-cross-model (${auditorModel}).`);
    }
    const canonicalAuditor = getAgentDefinition(next.id)?.auditorModel;
    if (next.auditorModel && next.auditorModel !== canonicalAuditor && modelFamilyOf(next.auditorModel) === modelFamilyOf(exec)) {
      violar(`'${next.id}': auditorModel (${next.auditorModel}) e executor (${exec}) não podem ser da mesma família.`);
    }
  }

  // -------------------------------------------------------------------------
  // Agentes — leitura
  // -------------------------------------------------------------------------
  async listEffectiveAgents(organizationId: string): Promise<{ total: number; agentes: EffectiveAgent[]; ocultos: string[] }> {
    await this.assertOrganization(organizationId);
    const catalog = await this.getCatalog(organizationId);
    return { total: catalog.views.length, agentes: catalog.views, ocultos: [...catalog.hidden] };
  }

  async getEffectiveAgent(organizationId: string, agentId: string): Promise<EffectiveAgent> {
    const catalog = await this.getCatalog(organizationId);
    const view = catalog.views.find((v) => v.id === agentId);
    if (!view) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta Organização.`);
    return view;
  }

  private async assertOrganization(organizationId: string): Promise<void> {
    if (!(await this.deps.store.getOrganizacao(organizationId))) {
      throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    }
  }

  // -------------------------------------------------------------------------
  // Agentes — escrita (toda escrita invalida o cache da Organização)
  // -------------------------------------------------------------------------
  async createAgent(organizationId: string, input: CreateAgentInput): Promise<EffectiveAgent> {
    await this.assertOrganization(organizationId);
    const catalog = await this.getCatalog(organizationId);
    if (isCanonicalAgentId(input.id)) {
      throw new GovernanceError("CONFLITO", `'${input.id}' é um id canônico: edite-o (PUT) em vez de criar.`);
    }
    if (catalog.byId.has(input.id) || (await this.deps.store.getAgente(organizationId, input.id, { incluirExcluidos: true }))) {
      throw new GovernanceError("CONFLITO", `Já existe um agente '${input.id}' nesta Organização.`);
    }
    const definition = AgentDefinitionSchema.parse({
      id: input.id,
      nome: input.nome,
      tier: input.tier,
      front: input.front,
      parentDirectorId: input.tier === 1 ? input.parentDirectorId ?? null : input.parentDirectorId,
      subordinateIds: [],
      descricao: input.descricao,
      minNivelPermissao: input.minNivelPermissao,
      defaultModel: input.defaultModel ?? DEFAULT_EXECUTOR_MODEL,
      ...(input.auditorModel ? { auditorModel: input.auditorModel } : {}),
      deterministicToolIds: input.deterministicToolIds,
      requiredExternalCapabilities: input.requiredExternalCapabilities,
      skillIds: input.skillIds,
      requiresCrossModelAudit: input.requiresCrossModelAudit,
      hasIrreversibleActions: input.hasIrreversibleActions,
      status: input.status,
    });
    this.assertHierarchy(catalog, definition);
    this.assertTools(definition.deterministicToolIds);
    this.assertCrossModel(catalog, definition);
    const { aprovador, atorUserId } = await this.atorFor(organizationId, input.ator, definition.status);
    try {
      await this.deps.store.upsertAgente(organizationId, {
        definition,
        trainingConfig: input.trainingConfig ?? emptyTrainingConfig(),
        origin: "custom",
        atorUserId,
        ...(aprovador ? { aprovador } : {}),
      });
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, definition.id);
  }

  async updateAgent(organizationId: string, agentId: string, patch: UpdateAgentInput): Promise<EffectiveAgent> {
    const catalog = await this.getCatalog(organizationId);
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta Organização.`);
    const record = catalog.records.get(agentId);
    if (isStructuralAgentId(agentId)) {
      if (patch.front !== undefined && patch.front !== current.front) {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `A frente do agente estrutural '${agentId}' é imutável.`);
      }
      if (patch.parentDirectorId !== undefined && patch.parentDirectorId !== current.parentDirectorId) {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `A posição hierárquica do agente estrutural '${agentId}' é imutável.`);
      }
      if (patch.status !== undefined && patch.status !== "ativo") {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `O agente estrutural '${agentId}' não pode ser desativado.`);
      }
    }
    const { ator, trainingConfig, ...fields } = patch;
    const defined = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<AgentDefinition>;
    const base = toAgentDefinition(current);
    const next = AgentDefinitionSchema.parse({
      ...base,
      ...defined,
      id: current.id,
      tier: current.tier,
      subordinateIds: [],
      parentDirectorId: current.tier === 2 ? (defined.parentDirectorId !== undefined ? defined.parentDirectorId : base.parentDirectorId) : current.parentDirectorId,
    });
    if (current.tier === 1 && defined.parentDirectorId !== undefined && defined.parentDirectorId !== null) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Diretores (Nível 1) não têm Diretor superior: use parentDirectorId null.");
    }
    if (current.tier !== 0) this.assertHierarchy(catalog, next);
    if (defined.deterministicToolIds) this.assertTools(defined.deterministicToolIds);
    this.assertCrossModel(catalog, next);
    const resultingStatus = next.status;
    const { aprovador, atorUserId } = await this.atorFor(organizationId, ator, resultingStatus);
    const training = trainingConfig ?? catalog.training.get(agentId) ?? emptyTrainingConfig();
    try {
      if (record) {
        const { id: _id, tier: _tier, ...semIdTier } = next;
        await this.deps.store.updateAgente(organizationId, agentId, {
          definition: semIdTier,
          ...(trainingConfig ? { trainingConfig } : {}),
          status: resultingStatus,
          atorUserId,
          ...(aprovador ? { aprovador } : {}),
        });
      } else {
        // Template canônico sem override: grava o `canonical_override` com a definição mesclada.
        await this.deps.store.upsertAgente(organizationId, {
          definition: next,
          trainingConfig: training,
          origin: "canonical_override",
          atorUserId,
          ...(aprovador ? { aprovador } : {}),
        });
      }
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, agentId);
  }

  async cloneAgent(organizationId: string, sourceAgentId: string, input: CloneAgentInput): Promise<EffectiveAgent> {
    const catalog = await this.getCatalog(organizationId);
    const source = catalog.byId.get(sourceAgentId);
    if (!source) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${sourceAgentId}' não existe (ou está oculto) nesta Organização.`);
    if (source.tier === 0) {
      throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", "Agentes estruturais de Nível 0 não podem ser clonados.");
    }
    if (isCanonicalAgentId(input.novoAgentId)) {
      throw new GovernanceError("CONFLITO", `'${input.novoAgentId}' é um id canônico.`);
    }
    if (
      catalog.byId.has(input.novoAgentId) ||
      (await this.deps.store.getAgente(organizationId, input.novoAgentId, { incluirExcluidos: true }))
    ) {
      throw new GovernanceError("CONFLITO", `Já existe um agente '${input.novoAgentId}' nesta Organização.`);
    }
    const parentDirectorId =
      source.tier === 1 ? null : input.parentDirectorId !== undefined ? input.parentDirectorId : source.parentDirectorId;
    const cloned = AgentDefinitionSchema.parse({
      ...toAgentDefinition(source),
      id: input.novoAgentId,
      nome: input.novoNome,
      parentDirectorId,
      subordinateIds: [],
      status: input.status,
    });
    this.assertHierarchy(catalog, cloned);
    this.assertCrossModel(catalog, cloned);
    const { aprovador, atorUserId } = await this.atorFor(organizationId, input.ator, input.status);
    try {
      await this.deps.store.cloneAgente(organizationId, {
        sourceAgentId,
        novoAgentId: input.novoAgentId,
        novoNome: input.novoNome,
        parentDirectorId,
        sourceDefinition: { ...toAgentDefinition(source), subordinateIds: [] },
        sourceTrainingConfig: catalog.training.get(sourceAgentId) ?? emptyTrainingConfig(),
        status: input.status,
        atorUserId,
        ...(aprovador ? { aprovador } : {}),
      });
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, input.novoAgentId);
  }

  async deleteAgent(organizationId: string, agentId: string, ator?: AtorRef): Promise<DeleteAgentResult> {
    if (isStructuralAgentId(agentId)) {
      throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `O agente estrutural '${agentId}' (Nível 0) não pode ser apagado.`);
    }
    const catalog = await this.getCatalog(organizationId);
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou já está oculto) nesta Organização.`);
    if (current.tier === 1) {
      const subs = catalog.definitions.filter((d) => d.tier === 2 && d.parentDirectorId === agentId).map((d) => d.id);
      if (subs.length > 0) {
        throw new GovernanceError("CONFLITO", `O Diretor '${agentId}' ainda tem subordinados vigentes: ${subs.join(", ")}.`);
      }
    }
    const { atorUserId } = await this.atorFor(organizationId, ator, "inativo");
    try {
      const out = await this.deps.store.deleteAgente(organizationId, agentId, {
        atorUserId,
        ...(isCanonicalAgentId(agentId) ? { canonicalSnapshot: { ...toAgentDefinition(current), subordinateIds: [] } } : {}),
      });
      return { agentId: out.agentId, modo: out.modo };
    } finally {
      this.invalidate(organizationId);
    }
  }

  // -------------------------------------------------------------------------
  // POPs / Skills (`SKILL.md`) com versões
  // -------------------------------------------------------------------------
  private canonicalSkill(name: string): SkillPopDocument | undefined {
    return this.deps.canonicalSkills.find((s) => s.frontmatter.name === name);
  }

  /** Versões vigentes (não excluídas) agrupadas por POP, mais recente primeiro. */
  private async orgVersions(organizationId: string): Promise<Map<string, SkillDinamicaRecord[]>> {
    const rows = await this.deps.store.listSkillsDinamicas(organizationId);
    const out = new Map<string, SkillDinamicaRecord[]>();
    for (const r of rows) {
      if (r.deletedAt) continue;
      const list = out.get(r.skillName) ?? [];
      list.push(r);
      out.set(r.skillName, list);
    }
    for (const list of out.values()) list.sort((a, b) => b.versao - a.versao);
    return out;
  }

  async listSkills(organizationId: string): Promise<{ total: number; skills: SkillCatalogEntry[] }> {
    await this.assertOrganization(organizationId);
    const versions = await this.orgVersions(organizationId);
    const entries: SkillCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const doc of this.deps.canonicalSkills) {
      const name = doc.frontmatter.name;
      seen.add(name);
      const latest = versions.get(name)?.[0];
      entries.push(this.skillEntry(doc, latest, latest ? "organization_override" : "canonical_git"));
    }
    for (const [name, list] of versions) {
      if (seen.has(name)) continue;
      const latest = list[0]!;
      entries.push(this.skillEntry(skillDocFromRecord(latest), latest, "custom"));
    }
    return { total: entries.length, skills: entries };
  }

  private skillEntry(doc: SkillPopDocument, latest: SkillDinamicaRecord | undefined, source: SkillCatalogEntry["source"]): SkillCatalogEntry {
    const fm = latest?.frontmatter ?? doc.frontmatter;
    return SkillCatalogEntrySchema.parse({
      name: fm.name,
      agentId: fm.agentId,
      directorId: fm.directorId,
      description: fm.description,
      source,
      status: latest?.status ?? "ativo",
      version: fm.version,
      versao: latest?.versao ?? null,
      hasOverride: latest !== undefined && this.canonicalSkill(fm.name) !== undefined,
      deletable: latest !== undefined,
      frontmatter: fm,
      instructions: latest?.instructions ?? doc.instructions,
      references: latest?.referencesJson ?? doc.references ?? {},
      atualizadoEm: latest?.criadoEm ?? null,
    });
  }

  /** Monta e VALIDA o documento do POP (`skillMarkdown` OU `frontmatter` + `instructions`). */
  private async buildSkillDocument(
    organizationId: string,
    input: UpsertSkillInput,
    base?: { frontmatter: SkillPopFrontmatter; instructions: string; references: Record<string, string> },
  ): Promise<SkillPopDocument> {
    let doc: SkillPopDocument;
    if (input.skillMarkdown) {
      try {
        doc = parseSkillMarkdown(input.skillMarkdown, {
          source: "organization_override",
          ...(input.references ? { references: input.references } : {}),
        });
      } catch (error) {
        const issues: ValidationIssue[] =
          error instanceof SkillParseError && error.issues?.length
            ? error.issues.map((m) => ({ code: "INVALID_FRONTMATTER_SCHEMA" as const, message: m }))
            : [{ code: "INVALID_MARKDOWN_OR_YAML" as const, message: error instanceof Error ? error.message : String(error) }];
        throw new SkillValidationError("SKILL.md inválido.", issues);
      }
    } else {
      const frontmatter = input.frontmatter ?? base?.frontmatter;
      const instructions = input.instructions ?? base?.instructions;
      if (!frontmatter || !instructions) {
        throw new SkillValidationError("Informe `skillMarkdown` ou o par `frontmatter` + `instructions`.", [
          { code: "INVALID_FRONTMATTER_SCHEMA", message: "Corpo sem `skillMarkdown` nem `frontmatter` + `instructions`." },
        ]);
      }
      doc = {
        frontmatter,
        instructions,
        references: input.references ?? base?.references ?? {},
        source: "organization_override",
      };
    }
    const result = validateSkillPopDocument(doc, { knownDeterministicTools: [...this.toolIds] });
    if (!result.valid || !result.document) {
      throw new SkillValidationError(
        `POP inválido: ${result.errors.map((e) => e.message).join(" | ")}`,
        result.errors,
        result.warnings,
      );
    }
    const catalog = await this.getCatalog(organizationId);
    const agent = catalog.byId.get(result.document.frontmatter.agentId);
    if (!agent) {
      throw new SkillValidationError("POP inválido: agente inexistente nesta Organização.", [
        {
          code: "INVALID_FRONTMATTER_SCHEMA",
          field: "frontmatter.agentId",
          message: `O agente '${result.document.frontmatter.agentId}' não existe (ou está oculto) nesta Organização.`,
        },
      ]);
    }
    return { ...result.document, frontmatter: SkillPopFrontmatterSchema.parse(result.document.frontmatter) };
  }

  async createSkill(organizationId: string, input: UpsertSkillInput): Promise<SkillVersionRecord> {
    await this.assertOrganization(organizationId);
    const doc = await this.buildSkillDocument(organizationId, input);
    const name = doc.frontmatter.name;
    const versions = await this.orgVersions(organizationId);
    if (versions.has(name)) {
      throw new GovernanceError("CONFLITO", `O POP '${name}' já tem versões nesta Organização: use PUT para gerar nova versão.`);
    }
    const status = input.status ?? "sandbox";
    const { aprovador, atorUserId } = await this.atorFor(organizationId, input.ator, status);
    try {
      const rec = await this.deps.store.createSkillDinamica(organizationId, {
        frontmatter: doc.frontmatter,
        instructions: doc.instructions,
        references: doc.references,
        status,
        criadoPor: atorUserId,
        notaVersao: input.notaVersao ?? null,
        ...(aprovador ? { aprovador } : {}),
      });
      return this.toVersionRecord(rec);
    } finally {
      this.invalidate(organizationId);
    }
  }

  async updateSkill(organizationId: string, skillName: string, input: UpsertSkillInput): Promise<SkillVersionRecord> {
    await this.assertOrganization(organizationId);
    const versions = await this.orgVersions(organizationId);
    const latest = versions.get(skillName)?.[0];
    const canonical = this.canonicalSkill(skillName);
    if (!latest && !canonical) throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
    const base = latest
      ? { frontmatter: latest.frontmatter, instructions: latest.instructions, references: latest.referencesJson ?? {} }
      : { frontmatter: canonical!.frontmatter, instructions: canonical!.instructions, references: canonical!.references ?? {} };
    const doc = await this.buildSkillDocument(organizationId, input, base);
    if (doc.frontmatter.name !== skillName) {
      throw new SkillValidationError("O `name` do frontmatter não pode mudar.", [
        { code: "INVALID_FRONTMATTER_SCHEMA", field: "frontmatter.name", message: `Esperado '${skillName}', recebido '${doc.frontmatter.name}'.` },
      ]);
    }
    const status = input.status ?? latest?.status ?? "sandbox";
    const { aprovador, atorUserId } = await this.atorFor(organizationId, input.ator, status);
    try {
      const rec = latest
        ? await this.deps.store.updateSkillDinamica(organizationId, skillName, {
            frontmatter: doc.frontmatter,
            instructions: doc.instructions,
            references: doc.references,
            status,
            criadoPor: atorUserId,
            notaVersao: input.notaVersao ?? null,
            ...(aprovador ? { aprovador } : {}),
          })
        : // POP canônico do Git sem versão na Organização: cria a versão 1 do override.
          await this.deps.store.createSkillDinamica(organizationId, {
            frontmatter: doc.frontmatter,
            instructions: doc.instructions,
            references: doc.references,
            status,
            criadoPor: atorUserId,
            notaVersao: input.notaVersao ?? null,
            ...(aprovador ? { aprovador } : {}),
          });
      return this.toVersionRecord(rec);
    } finally {
      this.invalidate(organizationId);
    }
  }

  async deleteSkill(organizationId: string, skillName: string, ator?: AtorRef): Promise<{ skillName: string; versoesAfetadas: number }> {
    await this.assertOrganization(organizationId);
    const versions = await this.orgVersions(organizationId);
    if (!versions.has(skillName)) {
      if (this.canonicalSkill(skillName)) {
        throw new GovernanceError("CONFLITO", `O POP '${skillName}' é canônico (Git) e não tem versões nesta Organização para apagar.`);
      }
      throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
    }
    const { atorUserId } = await this.atorFor(organizationId, ator, "inativo");
    try {
      return await this.deps.store.deleteSkillDinamica(organizationId, skillName, { atorUserId });
    } finally {
      this.invalidate(organizationId);
    }
  }

  async listSkillVersions(organizationId: string, skillName: string): Promise<{ skillName: string; versoes: SkillVersionRecord[] }> {
    await this.assertOrganization(organizationId);
    const rows = await this.deps.store.listSkillVersions(organizationId, skillName);
    if (rows.length === 0 && !this.canonicalSkill(skillName)) {
      throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
    }
    const versoes = [...rows].sort((a, b) => b.versao - a.versao).map((r) => this.toVersionRecord(r));
    return { skillName, versoes };
  }

  private toVersionRecord(r: SkillDinamicaRecord): SkillVersionRecord {
    return SkillVersionRecordSchema.parse({
      id: r.id,
      organizationId: r.organizationId,
      skillName: r.skillName,
      agentId: r.agentId,
      versao: r.versao,
      status: r.status,
      frontmatter: r.frontmatter,
      instructions: r.instructions,
      references: r.referencesJson ?? {},
      notaVersao: r.notaVersao ?? null,
      criadoPor: r.criadoPor ?? null,
      criadoEm: r.criadoEm,
      deletedAt: r.deletedAt ?? null,
    });
  }

  // -------------------------------------------------------------------------
  // Playground Multi-Persona
  // -------------------------------------------------------------------------
  async listPersonas(organizationId: string): Promise<{ personas: PlaygroundPersona[] }> {
    const { store } = this.deps;
    await this.assertOrganization(organizationId);
    const [usuarios, grupos] = await Promise.all([store.listUsuarios(organizationId), store.listGruposWhatsapp(organizationId)]);
    const gruposOut = grupos.filter((g) => g.ativo).map((g) => ({ wahaGroupId: g.wahaGroupId, nome: g.nome }));
    const personas: PlaygroundPersona[] = [];
    for (const u of usuarios) {
      if (!u.ativo) continue;
      const papeis = await store.listPapeisDoUsuario(organizationId, u.id);
      const carteira = await store.listCarteiraDoUsuario(organizationId, u.id).catch(() => []);
      const maxNivel = papeis.reduce<number>((max, p) => Math.max(max, p.nivelPermissao), 0) as NivelPermissao;
      personas.push({
        userId: u.id,
        organizationId,
        nome: u.nome,
        telefoneWhatsapp: u.telefoneWhatsapp,
        maxNivelPermissao: maxNivel,
        papeis: papeis.map((p) => p.nome),
        carteira,
        grupos: gruposOut,
      });
    }
    return { personas };
  }
}
